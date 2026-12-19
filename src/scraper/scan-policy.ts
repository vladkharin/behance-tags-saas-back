import { BadRequestException } from '@nestjs/common';
import { BehanceProviderError } from './behance-response';

export interface PartialScan {
  selected: string[];
  owner: string;
}

export function validateSubset(input: unknown, active: string[]): string[] {
  const available = new Set(active);
  if (
    !Array.isArray(input) ||
    !input.length ||
    input.length > 500 ||
    input.length >= available.size ||
    new Set(input).size !== input.length ||
    input.some(
      (name) =>
        typeof name !== 'string' || !name.trim() || !available.has(name),
    )
  ) {
    throw new BadRequestException(
      'Выберите часть активных тегов проекта без повторов.',
    );
  }
  return input;
}

// Keep diagnostics after a later success clears the project error. Never persist
// upstream response bodies, session information, project URLs or tag text.
export function failureSource(error: unknown): string {
  if (error instanceof BehanceProviderError) {
    return [
      'analysis',
      error.stage,
      error.status ?? 'none',
      error.reasonCode,
    ].join(':');
  }
  return error instanceof BadRequestException
    ? 'analysis:validation'
    : 'analysis:internal';
}

export function retryDelayMs(
  error: string | null,
  attempted: Date | null,
  now: number,
) {
  if (
    !attempted ||
    !error?.includes('Автоматические повторы этой задачи остановлены.')
  )
    return 0;
  const delay = error.includes('HTTP 429') ? 300_000 : 60_000;
  return Math.max(0, attempted.getTime() + delay - now);
}
