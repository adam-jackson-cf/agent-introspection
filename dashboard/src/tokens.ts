const color = (token: string) => `var(--color-${token})`;

export const HARNESS_TOKENS = [
  color("cat-1"),
  color("cat-2"),
  color("cat-3"),
  color("cat-4"),
  color("cat-5"),
  color("cat-9"),
  color("cat-10"),
  color("cat-11"),
] as const;

export const PART_TOKENS = [
  color("cat-6"),
  color("cat-7"),
  color("cat-8"),
] as const;

export const OTHER_TOKEN = color("other");
