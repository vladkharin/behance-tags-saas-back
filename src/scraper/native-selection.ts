import type { Prisma } from '@prisma/client';
import { normalizeTags } from './tag-normalization';

/** Internal queue options. Never accepted by an HTTP DTO. */
export interface ImportOptions {
  replaceNativeSelectionOnSuccess?: true;
  expectedNativeTags?: string[];
}

/** Verified native tags carried together with the explicit replacement opt-in. */
export interface NativeSelection {
  replaceNativeSelectionOnSuccess: true;
  nativeTags: string[];
}

export function normalizeNativeSelectionTags(input: unknown): string[] {
  if (
    !Array.isArray(input) ||
    input.length === 0 ||
    !Array.from(input).every(
      (tag: unknown) =>
        typeof tag === 'string' && normalizeTags([tag]).length === 1,
    )
  ) {
    throw new Error('Native selection requires nonempty tag strings');
  }
  const tags = normalizeTags(input as string[]);
  if (tags.length > 10) {
    throw new Error('Native selection supports at most 10 unique tags');
  }
  return tags;
}

export function normalizeImportOptions(
  input: unknown,
): ImportOptions | undefined {
  if (input === undefined) return undefined;
  if (
    input === null ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    Object.keys(input).some(
      (key) =>
        key !== 'replaceNativeSelectionOnSuccess' &&
        key !== 'expectedNativeTags',
    )
  ) {
    throw new Error('Invalid internal import options');
  }
  if (!Object.hasOwn(input, 'replaceNativeSelectionOnSuccess')) {
    if (Object.hasOwn(input, 'expectedNativeTags')) {
      throw new Error('Expected native tags require explicit replacement');
    }
    return undefined;
  }
  if (
    (input as Record<string, unknown>).replaceNativeSelectionOnSuccess !== true
  ) {
    throw new Error('Native selection replacement requires explicit true');
  }
  const expectedNativeTags = (input as Record<string, unknown>)
    .expectedNativeTags;
  return {
    replaceNativeSelectionOnSuccess: true,
    ...(expectedNativeTags === undefined
      ? {}
      : {
          expectedNativeTags: normalizeNativeSelectionTags(expectedNativeTags),
        }),
  };
}

export function normalizeNativeSelection(input: unknown): NativeSelection {
  if (
    input === null ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    !Object.hasOwn(input, 'replaceNativeSelectionOnSuccess') ||
    !Object.hasOwn(input, 'nativeTags') ||
    Object.keys(input).some(
      (key) =>
        key !== 'replaceNativeSelectionOnSuccess' && key !== 'nativeTags',
    ) ||
    (input as Record<string, unknown>).replaceNativeSelectionOnSuccess !== true
  ) {
    throw new Error('Invalid internal native selection');
  }
  return {
    replaceNativeSelectionOnSuccess: true,
    nativeTags: normalizeNativeSelectionTags(
      (input as Record<string, unknown>).nativeTags,
    ),
  };
}

/** Must run inside the same transaction as all measured ranks and their charge. */
export async function replaceNativeSelection(
  tx: Pick<Prisma.TransactionClient, 'projectTag'>,
  projectId: string,
  normalizedTags: readonly string[],
): Promise<void> {
  if (typeof projectId !== 'string' || projectId.trim().length === 0) {
    throw new Error('Native selection requires a project');
  }
  const names = normalizeNativeSelectionTags(normalizedTags);
  await tx.projectTag.updateMany({
    where: {
      projectId,
      tag: { name: { notIn: names } },
      OR: [{ isActive: true }, { onChart: true }],
    },
    data: { isActive: false, onChart: false },
  });
}
