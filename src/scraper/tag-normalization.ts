export function normalizeTags(...lists: string[][]): string[] {
  return [
    ...new Set(
      lists
        .flat()
        .map((tag) =>
          tag
            .trim()
            .replace(/^#+\s*/, '')
            .trim()
            .replace(/\s+/g, ' ')
            .toLowerCase(),
        )
        .filter(Boolean),
    ),
  ];
}
